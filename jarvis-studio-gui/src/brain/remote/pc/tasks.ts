/**
 * Task protocol v2, client side: one in-flight task with a stable id and
 * idempotency key, explicit acceptance, resubscribe with an event cursor, contiguous
 * sequence handling, watchdogs, cancellation, approvals keyed by task, and
 * completion ONLY from a correlated terminal event/status. Ambient chat/telemetry
 * can never complete or keep a task alive.
 */

import type { ToolResult } from "../../types";
import { ApprovalBook, approvalChallengeOf } from "./approvals";
import { newId, objectOf } from "./envelope";
import type { SignedOutbox } from "./outbox";
import type { HostSession } from "./session";
import {
  eventPayload,
  isTerminalKind,
  isTerminalState,
  kindOf,
  stateOf,
  terminalResult,
} from "./taskResult";
import { PROTOCOL_VERSION, type RemoteEvent } from "./types";

export type TaskKind = "browser" | "computer" | "research" | "auto";

export interface Pending {
  onProgress?: (event: RemoteEvent) => void;
  resolve: (r: ToolResult) => void;
  done: boolean;
  taskId: string;
  idempotencyKey: string;
  goal: string;
  /** Transient only, retained until acceptance for an idempotent reconnect. */
  passkey: string;
  /** Which PC surface runs this task — 'computer' drives native apps/files, 'browser'
   *  the web, 'research' the PC's research agent (agents.ts), 'auto' lets the DESKTOP
   *  classify (used by live-view command mode). */
  kind: TaskKind;
  accepted: boolean;
  lastSeq: number;
  bufferedEvents: Map<number, string>;
  replayRequested: boolean;
  warnings: string[];
  /** The PC is asking the user something (permission/clarify) → idle watchdog paused. */
  awaitingUser: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  maxTimer: ReturnType<typeof setTimeout> | null;
  awaitingTimer: ReturnType<typeof setTimeout> | null;
}

/** A parsed host message (already signature-verified by the caller). */
export interface HostMessage {
  v?: unknown;
  event?: unknown;
  data?: unknown;
  task_id?: unknown;
  seq?: unknown;
  auth?: unknown;
}

export interface TaskRunnerDeps {
  outbox: SignedOutbox;
  session: HostSession;
  approvals: ApprovalBook;
  /** Forward an event to the UI observer (errors are swallowed here). */
  emit(ev: RemoteEvent): void;
  idleMs: number;
  maxMs: number;
  awaitingMs: number;
}

export class TaskRunner {
  pending: Pending | null = null;
  private taskGeneration = 0;

  constructor(private readonly deps: TaskRunnerDeps) {}

  /** The generation changes whenever a caller cancels or the link is closed. */
  get generation(): number {
    return this.taskGeneration;
  }

  bumpGeneration(): void {
    this.taskGeneration += 1;
  }

  private send(payload: unknown): boolean {
    return this.deps.outbox.send(payload);
  }

  /** Claim the task slot and submit. The caller has already checked it is free. */
  start(
    g: string,
    kind: TaskKind,
    passkey: string,
    onProgress?: (event: RemoteEvent) => void,
  ): Promise<ToolResult> {
    return new Promise<ToolResult>((resolve) => {
      const taskId = newId("task");
      const p: Pending = {
        onProgress,
        resolve,
        done: false,
        taskId,
        idempotencyKey: newId("idem"),
        goal: g,
        passkey,
        kind,
        accepted: false,
        lastSeq: 0,
        bufferedEvents: new Map(),
        replayRequested: false,
        warnings: [],
        awaitingUser: false,
        idleTimer: null,
        maxTimer: null,
        awaitingTimer: null,
      };
      this.pending = p;
      p.maxTimer = setTimeout(() => {
        this.cancelPending("deadline_exceeded");
        this.settle({
          ok: false,
          summary: "That PC task exceeded its deadline, sir — I asked the PC to cancel it.",
          error: "deadline_exceeded",
        });
      }, this.deps.maxMs);
      this.bumpIdle();
      const sent = this.submitPending(p);
      if (!sent) {
        this.settle({
          ok: false,
          summary: "I couldn't send that to your PC, sir — the link dropped.",
        });
      }
    });
  }

  /** Send or idempotently re-send a task submission. */
  private submitPending(p: Pending): boolean {
    return this.send({
      v: PROTOCOL_VERSION,
      type: "task.submit",
      request_id: newId("request"),
      data: {
        task_id: p.taskId,
        idempotency_key: p.idempotencyKey,
        source_device: this.deps.session.deviceId,
        goal: p.goal,
        passkey: p.passkey,
        kind: p.kind,
        capability_profile: "remote_default",
        deadline_ms: this.deps.maxMs,
      },
    });
  }

  /** Restore a pending task after reconnect without relying on global broadcasts. */
  resumePending(): void {
    const p = this.pending;
    if (!p || p.done) return;
    if (p.accepted) {
      this.send({
        v: PROTOCOL_VERSION,
        type: "task.subscribe",
        data: { task_id: p.taskId, resume_after_seq: p.lastSeq },
      });
      this.send({
        v: PROTOCOL_VERSION,
        type: "task.status",
        data: { task_id: p.taskId },
      });
    } else {
      this.submitPending(p);
    }
    if (!p.awaitingUser) this.bumpIdle();
  }

  /** Request cancellation of the in-flight durable desktop task. */
  cancelTask(reason = "user_cancelled"): boolean {
    this.taskGeneration += 1;
    const p = this.pending;
    if (!p || p.done) return false;
    const sent = this.cancelPending(reason);
    this.settle({ ok: false, summary: "Stopped the PC task, sir.", error: reason });
    return sent;
  }

  private cancelPending(reason: string): boolean {
    const p = this.pending;
    if (!p || p.done) return false;
    return this.send({
      v: PROTOCOL_VERSION,
      type: "task.cancel",
      data: { task_id: p.taskId, reason },
    });
  }

  /** Cancel the in-flight task, resolving with whether the cancel really went out. */
  async cancelTaskConfirmed(reason = "user_cancelled"): Promise<boolean> {
    this.taskGeneration += 1;
    const p = this.pending;
    if (!p || p.done) return false;
    const sent = await this.deps.outbox.sendConfirmed({
      v: PROTOCOL_VERSION,
      type: "task.cancel",
      data: { task_id: p.taskId, reason },
    });
    this.settle({ ok: false, summary: "Stopped the PC task, sir.", error: reason });
    return sent;
  }

  /** (Re)start the no-events-from-the-PC watchdog for the in-flight task. */
  private bumpIdle(): void {
    const p = this.pending;
    if (!p) return;
    if (p.idleTimer) clearTimeout(p.idleTimer);
    p.idleTimer = setTimeout(() => {
      this.cancelPending("client_stalled");
      this.settle({
        ok: false,
        summary: "The PC task stopped making verified progress, sir — I asked it to cancel.",
        error: "client_stalled",
      });
    }, this.deps.idleMs);
  }

  /** The PC asked the user something: pause the stall watchdog, start a longer one. */
  private enterAwaitingUser(p: Pending): void {
    p.awaitingUser = true;
    if (p.idleTimer) {
      clearTimeout(p.idleTimer);
      p.idleTimer = null;
    }
    if (p.awaitingTimer) clearTimeout(p.awaitingTimer);
    p.awaitingTimer = setTimeout(() => {
      this.cancelPending("approval_timeout");
      this.settle({
        ok: false,
        summary: "That PC task needed attention and the approval window expired, sir.",
        error: "approval_timeout",
      });
    }, this.deps.awaitingMs);
  }

  /** User answered (or the backend dismissed the prompt): back to normal watchdogging. */
  private resumeFromUser(): void {
    const p = this.pending;
    if (!p || p.done || !p.awaitingUser) return;
    p.awaitingUser = false;
    if (p.awaitingTimer) {
      clearTimeout(p.awaitingTimer);
      p.awaitingTimer = null;
    }
    this.bumpIdle();
  }

  /** Answer one exact, host-signed and unexpired approval challenge. */
  respondPermission(id: unknown, approved: boolean): boolean {
    const { approvals } = this.deps;
    if (typeof id !== "string" || !id) return false;
    // Find the challenge this answer is FOR by its step id, rather than assuming the
    // only outstanding one is the right one.
    const challenge = [...approvals.active.values()].find((c) => c.stepId === id);
    const p = this.pending;
    const authorized =
      Boolean(p && !p.done && p.taskId === challenge?.taskId) ||
      Boolean(challenge && approvals.subscribedTaskIds.has(challenge.taskId));
    if (!challenge || !authorized || challenge.expiresAtMs <= Date.now()) {
      if (challenge && challenge.expiresAtMs <= Date.now()) {
        approvals.active.delete(challenge.taskId);
      }
      return false;
    }
    const sent = this.send({
      v: PROTOCOL_VERSION,
      type: "approval.response",
      data: {
        task_id: challenge.taskId,
        approval_id: challenge.approvalId,
        step_id: challenge.stepId,
        action_digest: challenge.actionDigest,
        approved: approved === true,
        expires_at: challenge.expiresAt,
      },
    });
    // Once queued for signing the response is one-shot. Do not resume locally:
    // only the host's signed approval.resolved event can release the wait state.
    if (sent) approvals.active.delete(challenge.taskId);
    return sent;
  }

  /** Answer (or skip, with "") a mid-task clarify question from the PC. */
  respondClarify(id: unknown, answer: string): void {
    this.resumeFromUser();
    const taskId = this.pending?.taskId;
    this.send({
      v: PROTOCOL_VERSION,
      type: "task.answer",
      data: { task_id: taskId, prompt_id: id, answer },
    });
  }

  settle(result: ToolResult): void {
    const p = this.pending;
    if (!p || p.done) return;
    p.done = true;
    p.passkey = "";
    if (p.idleTimer) clearTimeout(p.idleTimer);
    if (p.maxTimer) clearTimeout(p.maxTimer);
    if (p.awaitingTimer) clearTimeout(p.awaitingTimer);
    this.deps.approvals.active.delete(p.taskId);
    this.pending = null;
    p.resolve(result);
    // Tell the HUD the task is over so any open permission/clarify dialog clears,
    // even when we gave up client-side (no agent_task_end came from the PC).
    this.deps.emit({ event: "remote_task_settled", data: result });
  }

  failPending(summary: string): void {
    if (this.pending && !this.pending.done) this.settle({ ok: false, summary, error: "link_lost" });
  }

  /** The link dropped: pause the *idle* watchdog and keep the absolute deadline
   *  running; reconnect will replay only this task's missed events after lastSeq. */
  pauseIdleWatchdog(): void {
    if (this.pending?.idleTimer) {
      clearTimeout(this.pending.idleTimer);
      this.pending.idleTimer = null;
    }
  }

  /**
   * Route one verified, authenticated host message: sequence handling, approval
   * bookkeeping, forwarding to observers, and task state transitions.
   * `isCurrent` says whether the originating socket is still the live one;
   * `reprocess` feeds a buffered row back through the same pipeline.
   */
  async handleEvent(
    raw: string,
    msg: HostMessage,
    event: string,
    isCurrent: () => boolean,
    reprocess: (raw: string) => Promise<void>,
  ): Promise<void> {
    const { approvals } = this.deps;
    const data = msg.data;
    const nestedTaskId =
      data && typeof data === "object" ? (data as { task_id?: unknown }).task_id : undefined;
    const taskId =
      typeof msg.task_id === "string"
        ? msg.task_id
        : typeof nestedTaskId === "string"
          ? nestedTaskId
          : undefined;
    const seq =
      typeof msg.seq === "number" && Number.isSafeInteger(msg.seq) && msg.seq >= 0
        ? msg.seq
        : undefined;

    const p = this.pending;
    const correlated = Boolean(p && !p.done && taskId === p.taskId);
    const approvalAuthorized =
      correlated || Boolean(taskId && approvals.subscribedTaskIds.has(taskId));

    // Apply only a CONTIGUOUS durable sequence. A live event can race replay after
    // reconnect; advancing straight to the highest sequence would permanently
    // discard the missing rows. Buffer gaps and ask the host to replay from the
    // last contiguous cursor. Sequence 0 remains an out-of-band snapshot/ack.
    if (correlated && seq !== undefined && seq > 0) {
      if (seq <= p!.lastSeq) return;
      if (seq > p!.lastSeq + 1) {
        p!.bufferedEvents.set(seq, raw);
        if (!p!.replayRequested) {
          p!.replayRequested = true;
          this.send({
            v: PROTOCOL_VERSION,
            type: "task.subscribe",
            data: { task_id: p!.taskId, resume_after_seq: p!.lastSeq },
          });
        }
        return;
      }
      p!.lastSeq = seq;
      p!.replayRequested = false;
    }

    const nestedKind = event === "task.event" ? kindOf(data) : "";
    const isApprovalChallenge =
      event === "approval.challenge" || nestedKind === "approval.challenge";
    const isApprovalResolved = event === "approval.resolved" || nestedKind === "approval.resolved";
    let forward = true;
    if (isApprovalChallenge) {
      // A newer signed challenge replaces the old one even when malformed — but only
      // the one for THIS task, so a second task's challenge can't invalidate a
      // dialog the user is currently looking at for a different task.
      if (taskId) approvals.active.delete(taskId);
      const parsed = approvalAuthorized
        ? approvalChallengeOf(event === "task.event" ? eventPayload(data) : data, taskId || "")
        : null;
      if (parsed) approvals.active.set(parsed.taskId, parsed);
      else forward = false;
    } else if (isApprovalResolved && correlated) {
      if (taskId) approvals.active.delete(taskId);
    }

    // Forward every non-duplicate message for diagnostics/UI, with correlation
    // metadata kept out of the legacy data payload.
    if (forward) {
      try {
        const forwarded = {
          event,
          data,
          taskId,
          seq,
          version: typeof msg.v === "number" ? msg.v : undefined,
        };
        if (correlated && p && !p.done) {
          try {
            p.onProgress?.(forwarded);
          } catch {
            /* Observer only. */
          }
        }
        this.deps.emit(forwarded);
      } catch {
        /* a UI callback must never break the socket */
      }
    }

    if (!p || p.done || !correlated) return;
    if (!isCurrent()) return;
    // Only a correlated task message proves progress. Weather, telemetry, a local
    // HUD conversation, or another phone's task can never extend this watchdog.
    if (!p.awaitingUser) this.bumpIdle();

    switch (event) {
      case "task.accepted": {
        p.accepted = true;
        p.passkey = "";
        this.send({
          v: PROTOCOL_VERSION,
          type: "task.subscribe",
          data: { task_id: p.taskId, resume_after_seq: p.lastSeq },
        });
        const acceptedState = stateOf(data);
        if (isTerminalState(acceptedState)) this.settle(terminalResult(data));
        break;
      }
      case "task.status": {
        const state = stateOf(data);
        if (state === "waiting_for_approval" || state === "suspended") {
          this.enterAwaitingUser(p);
        } else if (p.awaitingUser) {
          this.resumeFromUser();
        }
        if (isTerminalState(state)) this.settle(terminalResult(data));
        break;
      }
      case "task.event": {
        const kind = kindOf(data);
        if (
          (kind === "approval.challenge" && approvals.active.has(p.taskId)) ||
          kind === "clarification.challenge" ||
          kind === "waiting_for_approval"
        ) {
          this.enterAwaitingUser(p);
        } else if (kind === "approval.resolved" || kind === "clarification.resolved") {
          this.resumeFromUser();
        }
        if (isTerminalKind(kind)) this.settle(terminalResult(eventPayload(data)));
        break;
      }
      case "approval.challenge": {
        if (approvals.active.has(p.taskId)) this.enterAwaitingUser(p);
        break;
      }
      case "approval.resolved": {
        this.resumeFromUser();
        break;
      }
      case "task.cancelled": {
        this.settle(terminalResult({ ...(objectOf(data) ?? {}), state: "cancelled" }));
        break;
      }
    }

    // A newly applied row may close a buffered gap. Feed consecutive buffered
    // rows back through the same validator, one at a time, preserving UI order.
    const live = this.pending;
    if (live === p && !p.done) {
      const next = p.bufferedEvents.get(p.lastSeq + 1);
      if (next) {
        p.bufferedEvents.delete(p.lastSeq + 1);
        await reprocess(next);
      }
    }
  }
}

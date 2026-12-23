import { describe, expect, it } from "vitest";
import {
  ACTIVE_TASK_STATES,
  activeTaskBanner,
  bindNativeTask,
  forgetNativeTaskIds,
  loadKnownNativeTaskIds,
  loadKnownRemoteTaskCursors,
  loadRecoveredTaskShells,
  markTaskStopping,
  reduceNativeStatus,
  reduceRemoteTaskEvent,
  reduceRemoteTaskSnapshot,
  reduceTaskCenterAgentEvent,
  rememberNativeTaskId,
  rememberRemoteTaskCursor,
} from "./taskCenter.js";

class MemoryStorage {
  values = new Map<string, string>();

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, String(value));
  }

  removeItem(key: string) {
    this.values.delete(key);
  }
}

describe("Android Task Center reducer", () => {
  it("persists only opaque native ids and builds privacy-safe recovery shells", () => {
    const storage = new MemoryStorage();
    rememberNativeTaskId("native-123", storage as unknown as Storage);

    expect(loadKnownNativeTaskIds(storage as unknown as Storage)).toEqual(["native-123"]);
    expect(JSON.stringify([...storage.values.values()])).not.toContain("private goal");
    expect(loadRecoveredTaskShells(storage as unknown as Storage)).toEqual([
      expect.objectContaining({
        id: "native:native-123",
        nativeTaskId: "native-123",
        goal: "Recovered phone task",
        status: "recovering",
      }),
    ]);
  });

  it("binds the Room id to the existing phone activity instead of duplicating it", () => {
    const current = [
      {
        id: "legacy-phone-1",
        kind: "phone",
        goal: "Open Notes and save a draft",
        status: "running",
        items: [],
      },
    ];
    const next = bindNativeTask(current, {
      taskId: "room-1",
      goal: "Open Notes and save a draft",
      risk: "R1",
      deadlineAtMs: 1234,
    });

    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({
      id: "legacy-phone-1",
      nativeTaskId: "room-1",
      durable: true,
      status: "planning",
    });
  });

  it("retains only a PC task id/cursor and advances the reconnect cursor monotonically", () => {
    const storage = new MemoryStorage();
    rememberRemoteTaskCursor("pc-task-7", 9, storage as unknown as Storage);
    rememberRemoteTaskCursor("pc-task-7", 4, storage as unknown as Storage);

    expect(loadKnownRemoteTaskCursors(storage as unknown as Storage)).toEqual([
      { taskId: "pc-task-7", lastSeq: 9 },
    ]);
    expect(loadRecoveredTaskShells(storage as unknown as Storage)).toEqual([
      expect.objectContaining({
        id: "pc-task-7",
        source: "pc",
        goal: "Recovered PC task",
        status: "recovering",
        lastSeq: 9,
      }),
    ]);
    const raw = JSON.stringify([...storage.values.values()]);
    expect(raw).not.toContain("private goal");
    expect(raw).not.toContain("proof");
  });

  it("doesn't count recovered shells as active until the journal or host answers", () => {
    const storage = new MemoryStorage();
    rememberNativeTaskId("native-1", storage as unknown as Storage);
    rememberRemoteTaskCursor("pc-task-1", 3, storage as unknown as Storage);
    const shells = loadRecoveredTaskShells(storage as unknown as Storage);

    expect(shells).toHaveLength(2);
    expect(shells.some((task) => ACTIVE_TASK_STATES.has(task.status))).toBe(false);
    const live = reduceRemoteTaskEvent(shells, {
      event: "task.status",
      taskId: "pc-task-1",
      seq: 0,
      data: { state: "executing" },
    });
    expect(live.some((task) => ACTIVE_TASK_STATES.has(task.status))).toBe(true);
  });

  it("fills a recovered shell from the journal: its goal, and no claim marker as a step", () => {
    const storage = new MemoryStorage();
    rememberNativeTaskId("phone_1", storage as unknown as Storage);
    // What task_status returns for a finished operator task: Room keeps the last
    // checkpoint's receipt ("claim:pending-verification") after finishSucceeded.
    const tasks = reduceNativeStatus(
      loadRecoveredTaskShells(storage as unknown as Storage),
      {
        ok: true,
        taskId: "phone_1",
        goal: "Turn off Do Not Disturb",
        state: "succeeded",
        step: 3,
        receipt: "claim:pending-verification",
        result: "Do Not Disturb has been turned off.",
        verified: true,
        verificationDigest: "a".repeat(64),
        eventSeq: 9,
      },
      { recovered: true },
    );

    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ goal: "Turn off Do Not Disturb", status: "succeeded" });
    expect(tasks[0].items).toEqual([]);
    expect(ACTIVE_TASK_STATES.has(tasks[0].status)).toBe(false);
  });

  it("reconciles a safely suspended native task and ignores stale status polls", () => {
    let tasks = reduceNativeStatus(
      [],
      {
        ok: true,
        taskId: "room-2",
        state: "suspended",
        step: 4,
        receipt: "approval:send the final message",
        eventSeq: 8,
        updatedAtMs: 100,
      },
      { recovered: true },
    );

    expect(tasks[0]).toMatchObject({
      status: "suspended",
      currentStep: 4,
      waitingReason: "send the final message",
      nativeEventSeq: 8,
      recovered: true,
    });
    expect(tasks[0].recoveryInfo).toMatch(/safely suspended/i);

    tasks = reduceNativeStatus(tasks, {
      ok: true,
      taskId: "room-2",
      state: "executing",
      eventSeq: 7,
    });
    expect(tasks[0].status).toBe("suspended");
  });

  it("shows success proof only from a native-confirmed verification receipt", () => {
    const receipt =
      "aura.verify.v1:model:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const tasks = reduceNativeStatus([], {
      ok: true,
      taskId: "room-verified",
      state: "succeeded",
      result: "Saved the document.",
      receipt: "claim:Saved the document.",
      verified: true,
      verificationReceipt: receipt,
      eventSeq: 5,
    });

    expect(tasks[0]).toMatchObject({
      status: "succeeded",
      verified: true,
      proof: receipt,
    });
    expect(tasks[0].proof).not.toContain("claim:");
  });

  it("withholds legacy native success when no verification evidence exists", () => {
    const tasks = reduceNativeStatus([], {
      ok: true,
      taskId: "room-unverified",
      state: "succeeded",
      result: "Executor claimed success.",
      receipt: "claim:Executor claimed success.",
      verified: false,
      eventSeq: 2,
    });

    expect(tasks[0].status).toBe("failed");
    expect(tasks[0].proof).toBe("");
    expect(tasks[0].summary).toMatch(/withheld.*no verified evidence/i);
  });

  it("correlates interleaved PC tasks and deduplicates replay sequences", () => {
    let tasks = reduceRemoteTaskEvent([], {
      event: "task.accepted",
      taskId: "pc-a",
      seq: 1,
      data: { state: "queued", goal: "Create the report" },
    });
    tasks = reduceRemoteTaskEvent(tasks, {
      event: "task.accepted",
      taskId: "pc-b",
      seq: 1,
      data: { state: "queued", goal: "Organize Downloads" },
    });
    tasks = reduceRemoteTaskEvent(tasks, {
      event: "task.event",
      taskId: "pc-a",
      seq: 2,
      data: { state: "executing", payload: { message: "Opened Word" } },
    });
    tasks = reduceRemoteTaskEvent(tasks, {
      event: "task.event",
      taskId: "pc-a",
      seq: 2,
      data: { state: "failed", payload: { message: "stale duplicate" } },
    });

    expect(tasks.find((task) => task.id === "pc-a")).toMatchObject({
      status: "executing",
      lastSeq: 2,
    });
    expect(tasks.find((task) => task.id === "pc-b")).toMatchObject({ status: "queued" });
  });

  it("restores the authenticated host task index without forging replay cursors", () => {
    const tasks = reduceRemoteTaskSnapshot([], {
      event: "task.snapshot",
      data: {
        tasks: [
          {
            task_id: "pc-recovered",
            goal: "Create a local document",
            state: "succeeded",
            summary: "Saved report.docx",
            proof: "File exists and re-opened",
            event_seq: 12,
          },
        ],
      },
    });

    expect(tasks[0]).toMatchObject({
      id: "pc-recovered",
      status: "succeeded",
      summary: "Saved report.docx",
      proof: "File exists and re-opened",
      recovered: true,
      lastSeq: -1,
    });
  });

  it("keeps approvals display-only and does not accept legacy executor success as proof", () => {
    let tasks = reduceRemoteTaskEvent([], {
      event: "task.accepted",
      taskId: "pc-c",
      seq: 1,
      data: { state: "queued", goal: "Draft and send a post" },
    });
    tasks = reduceTaskCenterAgentEvent(tasks, {
      event: "agent_task",
      data: { id: "pc-c", kind: "computer", goal: "Draft and send a post" },
    });
    tasks = reduceTaskCenterAgentEvent(tasks, {
      event: "agent_task_end",
      data: { id: "pc-c", ok: true, summary: "Executor says done" },
    });
    expect(tasks[0].status).toBe("verifying");

    tasks = reduceRemoteTaskEvent(tasks, {
      event: "approval.challenge",
      taskId: "pc-c",
      seq: 3,
      data: {
        state: "suspended",
        risk: "R2",
        action: "publish",
        target: "Company page",
        consequence: "Makes the draft public",
      },
    });
    expect(tasks[0]).toMatchObject({
      status: "suspended",
      approval: {
        risk: "R2",
        action: "publish",
        target: "Company page",
        consequence: "Makes the draft public",
      },
    });
  });
});

describe("activeTaskBanner", () => {
  it("names what is running, and never calls JARVIS's own request a PC task", () => {
    const t = (kind: string, status = "running") => ({ kind, status });
    expect(activeTaskBanner([t("workflow")])).toEqual(["spark", "Working on it"]);
    expect(activeTaskBanner([t("workflow"), t("phone")])[1]).toBe("Working on this phone");
    expect(activeTaskBanner([t("tv")])[1]).toBe("Working on your TV");
    expect(activeTaskBanner([t("computer"), t("phone", "done")])[1]).toBe("Working on your PC");
  });
});

describe("STOP and recovered shells", () => {
  it("never turns a recovered or suspended task into an endless 'cancelling'", () => {
    const tasks = [
      { id: "native:a", nativeTaskId: "a", kind: "phone", status: "recovering" },
      { id: "native:b", nativeTaskId: "b", kind: "phone", status: "suspended" },
      { id: "native:c", nativeTaskId: "c", kind: "phone", status: "executing" },
    ];
    const after = ["a", "b", "c"].reduce((next, id) => markTaskStopping(next, id), tasks);
    expect(after.map((t) => t.status)).toEqual(["recovering", "suspended", "cancelling"]);
  });

  it("forgets ids the native journal has no record of", () => {
    const storage = new MemoryStorage();
    for (const id of ["old-1", "live", "old-2"]) rememberNativeTaskId(id, storage as unknown as Storage);
    forgetNativeTaskIds(["old-1", "old-2"], storage as unknown as Storage);
    expect(loadKnownNativeTaskIds(storage as unknown as Storage)).toEqual(["live"]);
  });
});

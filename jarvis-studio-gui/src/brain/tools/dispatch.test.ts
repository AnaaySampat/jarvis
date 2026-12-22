/**
 * `onDispatched` — the single place cross-cutting concerns hang off.
 *
 * dispatch() has two callers: the HUD's action buttons and the brain's tool loop.
 * Logging and HUD state-sync were wired only to the first, so the Agent Activity
 * log recorded button presses and NOTHING JARVIS did by voice, and a spoken
 * "make the HUD red" persisted without re-rendering. These pin the property that
 * fixes it: the hook fires for every action, from any caller, success or not.
 */

import { describe, expect, it, vi } from "vitest";
import { dispatch, type DispatchDeps } from "./dispatch";
import type { Platform } from "../platform";
import type { BrainConfig } from "../config";
import { forgetContactChoice, listContactChoices } from "../memory/contactChoices";
import { agentResult } from "../results";
import { saveArtifact } from "../artifacts";

function makeDeps(onDispatched: DispatchDeps["onDispatched"]) {
  const platform = {
    clock: {
      setAlarm: vi.fn(async () => ({ ok: true, summary: "alarm set" })),
      setTimer: vi.fn(async () => ({ ok: true, summary: "timer set" })),
      showAlarms: vi.fn(async () => ({ ok: true, summary: "" })),
      showTimers: vi.fn(async () => ({ ok: true, summary: "" })),
      dismissTimer: vi.fn(async () => ({ ok: true, summary: "" })),
    },
  } as unknown as Platform;
  const config: BrainConfig = { tier: "groq", model: "m", keys: { groq: ["k"] } };
  return { platform, config, onDispatched } as unknown as DispatchDeps;
}

describe("onDispatched", () => {
  it("enforces current permission availability for direct actions before invoking native", async () => {
    const deps = makeDeps(undefined);
    deps.getToolAvailability = async () => ({
      set_alarm: { state: "permission_required", reason: "Grant access first." },
    });
    const reply = await dispatch({ type: "clock", do: "alarm", hour: 7, minute: 0 }, deps);
    expect(reply).toMatchObject({ ok: false, error: "permission_required" });
    expect(deps.platform.clock.setAlarm).not.toHaveBeenCalled();
    // The user reads the reason; what the model does about it is the model's alone: a
    // composed "Failed: …" reply quoted "Call request_tool_access…" (device run 2026-12-17).
    expect(reply.summary).toBe("Grant access first.");
    expect(reply.note).toMatch(/request_tool_access/);
  });

  it("polls the original phone task after a lost start acknowledgement without resubmitting or failing it", async () => {
    vi.useFakeTimers();
    try {
      const deps = makeDeps(undefined);
      const operatorStart = vi.fn(async () => ({
        ok: false,
        error: "native_outcome_unknown",
        summary: "No start receipt.",
      }));
      const finishTask = vi.fn();
      deps.platform.phone = {
        isEnabled: async () => true,
        beginTask: async () => ({ ok: true, summary: "Journaled." }),
        operatorStart,
        finishTask,
        operatorStatus: async () => ({
          ok: true,
          done: true,
          result: {
            ok: true,
            summary: "Existing task completed.",
            error: null,
            needsApproval: false,
            acted: true,
            findings: [],
            verificationReceipt: `aura.verify.v1:model:${"a".repeat(64)}`,
          },
        }),
      };
      const pending = dispatch({ type: "phone_task", goal: "Read the Android version" }, deps);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await pending).toMatchObject({ ok: true, summary: "Existing task completed." });
      expect(operatorStart).toHaveBeenCalledOnce();
      expect(finishTask).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("hands the operator's plan to the task card, once per new plan", async () => {
    vi.useFakeTimers();
    try {
      const deps = makeDeps(undefined);
      const events: Array<{ event: string; data?: Record<string, unknown> }> = [];
      deps.onAgentEvent = (ev) => events.push(ev);
      const plans = [
        [],
        ["Open Clock", "Tap Alarm"],
        ["Open Clock", "Tap Alarm"],
        ["Open Clock", "Tap +"],
      ];
      let poll = 0;
      const operatorStatus = vi.fn(async () => {
        const plan = plans[Math.min(poll++, plans.length - 1)];
        return poll > plans.length
          ? {
              ok: true,
              done: true,
              plan,
              result: {
                ok: true,
                summary: "Alarm set.",
                error: null,
                needsApproval: false,
                acted: true,
                findings: [],
                verificationReceipt: `aura.verify.v1:model:${"a".repeat(64)}`,
              },
            }
          : { ok: true, done: false, steps: [], plan };
      });
      deps.platform.phone = {
        isEnabled: async () => true,
        beginTask: async () => ({ ok: true, summary: "Journaled." }),
        operatorStart: async () => ({ ok: true, summary: "Started." }),
        finishTask: vi.fn(),
        operatorStatus,
      };
      const pending = dispatch({ type: "phone_task", goal: "Set an alarm in Clock" }, deps);
      await vi.advanceTimersByTimeAsync(10_000);
      await pending;
      expect(events.filter((e) => e.event === "agent_plan").map((e) => e.data?.plan)).toEqual([
        ["Open Clock", "Tap Alarm"],
        ["Open Clock", "Tap +"],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads a finished phone task as soon as JARVIS comes back to the front, not a poll later", async () => {
    vi.useFakeTimers();
    let onVisible: (() => void) | undefined;
    const doc = {
      visibilityState: "hidden",
      addEventListener: vi.fn((_: string, fn: () => void) => {
        onVisible = fn;
      }),
      removeEventListener: vi.fn(() => {
        onVisible = undefined;
      }),
    };
    vi.stubGlobal("document", doc);
    try {
      const deps = makeDeps(undefined);
      let finished = false;
      const operatorStatus = vi.fn(async () =>
        finished
          ? {
              ok: true,
              done: true,
              result: {
                ok: true,
                summary: "Opened Settings.",
                error: null,
                needsApproval: false,
                acted: true,
                findings: [],
                verificationReceipt: `aura.verify.v1:model:${"a".repeat(64)}`,
              },
            }
          : { ok: true, done: false, steps: [] },
      );
      deps.platform.phone = {
        isEnabled: async () => true,
        beginTask: async () => ({ ok: true, summary: "Journaled." }),
        operatorStart: async () => ({ ok: true, summary: "Started." }),
        finishTask: vi.fn(),
        operatorStatus,
      };
      let settled = false;
      const pending = dispatch({ type: "phone_task", goal: "Open Settings" }, deps).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(operatorStatus).toHaveBeenCalledTimes(1);
      // Native records the result, then brings JARVIS forward.
      finished = true;
      doc.visibilityState = "visible";
      onVisible?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(true);
      expect(await pending).toMatchObject({ ok: true, summary: "Opened Settings." });
      expect(operatorStatus).toHaveBeenCalledTimes(2);
      expect(doc.removeEventListener).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
  it("distinguishes an unsaved calendar draft from an event with a saved id", async () => {
    const deps = makeDeps(undefined);
    const add = vi.fn(async (): Promise<{ ok: boolean; summary: string; eventId?: number }> => ({
      ok: true,
      summary: "Opened your calendar to add it — tap save.",
    }));
    const remove = vi.fn(async () => ({ ok: true, summary: "Removed from calendar." }));
    deps.platform.calendar = { add, remove } as unknown as Platform["calendar"];
    const spec = { type: "schedule", do: "add", time: "23:54", task: "calendar regression" };
    const draft = await dispatch(spec, deps);
    expect(draft.summary).toContain("tap save");
    expect(draft.summary).not.toContain("It's in your calendar too");
    await dispatch({ type: "schedule", do: "remove", task: spec.task }, deps);
    expect(remove).not.toHaveBeenCalled();
    add.mockResolvedValue({ ok: true, summary: "Added to your calendar.", eventId: 7429 });
    expect((await dispatch(spec, deps)).summary).toContain("It's in your calendar too");
    await dispatch({ type: "schedule", do: "remove", task: spec.task }, deps);
    expect(remove).toHaveBeenCalledWith(7429);
  });
  it("blocks agenda mutations and recursive consultation before either handler runs", async () => {
    const seen = vi.fn();
    const consultAgent = vi.fn();
    const deps = { ...makeDeps(seen), informationOnly: true, consultAgent };
    for (const spec of [
      { type: "schedule", do: "add", task: "Unexpected meeting" },
      { type: "consult_agent", agent: "content", question: "Send a message" },
    ]) {
      expect(await dispatch(spec, deps)).toMatchObject({ ok: false, error: "blocked" });
    }
    expect(consultAgent).not.toHaveBeenCalled();
    expect(seen).toHaveBeenCalledTimes(2);
  });
  it("fires for a successful action", async () => {
    const seen = vi.fn();
    const spec = { type: "clock", do: "timer", seconds: 60, label: "tea" };
    const result = await dispatch(spec, makeDeps(seen));
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith(spec, result);
  });

  it("fires for a FAILED action too — the activity log needs the failures most", async () => {
    const seen = vi.fn();
    const result = await dispatch({ type: "clock", do: "timer", seconds: 0 }, makeDeps(seen));
    expect(result.ok).toBe(false);
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ type: "clock" }), result);
  });

  it("fires for an unknown action rather than silently dropping it", async () => {
    const seen = vi.fn();
    await dispatch({ type: "not_a_real_tool" }, makeDeps(seen));
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("carries the screen config through, which is what re-renders the HUD", async () => {
    const seen = vi.fn();
    await dispatch({ type: "screen", do: "set_theme", hex: "#ff0000" }, makeDeps(seen));
    const [, result] = seen.mock.calls[0]!;
    expect(result.data).toBeDefined();
  });

  it("never lets a broken observer fail the action it observes", async () => {
    const boom = vi.fn(() => {
      throw new Error("panel exploded");
    });
    const result = await dispatch({ type: "clock", do: "timer", seconds: 60 }, makeDeps(boom));
    expect(result.ok).toBe(true);
  });

  it("is optional — dispatch works with no observer at all", async () => {
    const result = await dispatch({ type: "clock", do: "timer", seconds: 60 }, makeDeps(undefined));
    expect(result.ok).toBe(true);
  });
});

describe("media search recovery", () => {
  it("continues a normal play request through the operator but never widens a restricted PC/WhatsApp scope", async () => {
    const deps = makeDeps(undefined);
    const failure = { ok: false, summary: "Nothing started", error: "not_playing" };
    const device = vi.fn(async () => failure);
    const isEnabled = vi.fn(async () => false);
    deps.platform.direct = { device } as unknown as Platform["direct"];
    deps.platform.phone = { isEnabled } as unknown as Platform["phone"];
    deps.platform.openAccessibilitySettings = vi.fn(async () => ({
      ok: true,
      summary: "Opened Accessibility",
    }));
    const spec = { type: "play_media", query: "lofi instrumental", app: "spotify" };
    expect((await dispatch(spec, deps)).error).toBe("accessibility_disabled");
    expect(isEnabled).toHaveBeenCalledOnce();
    isEnabled.mockClear();
    expect(await dispatch(spec, { ...deps, onlyTools: new Set(["play_media"]) })).toEqual(failure);
    expect(isEnabled).not.toHaveBeenCalled();
  });
});

describe("one-step messages and calls", () => {
  const target = { name: "Mom", number: "+91 98200 12345", route: "chat", app: "whatsapp" };

  function commDeps(opts: {
    lookup?: unknown;
    decision?: "allow" | "deny" | "allow_task" | "unanswered";
    noApprover?: boolean;
  }) {
    const direct = {
      device: vi.fn(async () => ({ ok: true, summary: "done" })),
      resolveContact: vi.fn(async () => opts.lookup ?? { ok: true, target }),
      message: vi.fn(async () => ({ ok: true, summary: "Sent to Mom on WhatsApp." })),
      call: vi.fn(async () => ({ ok: true, summary: "Calling Mom." })),
      readNotifications: vi.fn(async () => ({
        ok: true,
        summary: "No notifications are showing.",
      })),
    };
    const authorizePhoneAction = vi.fn(async () => opts.decision ?? "allow");
    const deps = {
      platform: { direct } as unknown as Platform,
      config: { tier: "groq", model: "m", keys: { groq: ["k"] } },
      ...(opts.noApprover ? {} : { authorizePhoneAction }),
    } as unknown as DispatchDeps;
    return { deps, direct, authorizePhoneAction };
  }

  describe("attaching a file JARVIS made (trace 2026-12-14, prompt 1)", () => {
    const now = Date.now();
    async function made() {
      await saveArtifact({
        id: "jetpage1",
        title: "Fighter jet parts",
        kind: "page",
        content: "<!DOCTYPE html><h1>Jet</h1>",
        created: now,
        updated: now,
      });
      await saveArtifact({
        id: "jetdoc01",
        title: "How a fighter jet works",
        kind: "doc",
        content: "# Engines\n\nThrust **pushes**.",
        created: now,
        updated: now,
      });
    }
    function filed(decision: "allow" | "deny" = "allow") {
      const base = commDeps({ decision });
      const saveAttachment = vi.fn(async (name: string, content: string) => ({
        ok: true as const,
        path: `/cache/artifacts/outbox/x/${name}`,
        name,
        bytes: content.length,
      }));
      const decisions = {
        open: vi.fn(async () => "d1"),
        answer: vi.fn(async () => ({
          ok: true,
          summary:
            "I opened WhatsApp with Fighter-jet-parts.html attached for Mom. It isn't sent yet: check it's Mom's chat and tap Send.",
        })),
        status: vi.fn(async () => null),
      };
      Object.assign(base.direct, { saveAttachment, decisions });
      return { ...base, saveAttachment, decisions };
    }

    it("leaves words out of a file send, and tells the model so (device run 2026-12-17)", async () => {
      await made();
      const { deps, decisions, authorizePhoneAction } = filed();
      const res = await dispatch(
        { type: "message", to: "mom", text: "Here is the page", file: "jetpage1" },
        deps,
      );
      // WhatsApp sends a document without them: the card and notification never show them.
      expect(decisions.open).toHaveBeenCalledWith(
        "message",
        expect.any(String),
        "File: Fighter-jet-parts.html (web page, 27 bytes). You tap Send in WhatsApp.",
        expect.objectContaining({ text: "" }),
      );
      expect((authorizePhoneAction.mock.calls[0] as unknown[])[0]).not.toHaveProperty("text");
      expect(res.summary).not.toContain("Here is the page");
      expect(res.note).toMatch(/left out/);
    });

    it("asks about exactly that file and person, and reports it attached, not sent", async () => {
      await made();
      const { deps, decisions, saveAttachment, authorizePhoneAction } = filed();
      const res = await dispatch({ type: "message", to: "mom", text: "", file: "jetpage1" }, deps);
      expect(saveAttachment).toHaveBeenCalledWith(
        "Fighter-jet-parts.html",
        "<!DOCTYPE html><h1>Jet</h1>",
      );
      expect(decisions.open).toHaveBeenCalledWith(
        "message",
        "Send Fighter-jet-parts.html to Mom (+91 98200 12345) on WhatsApp?",
        "File: Fighter-jet-parts.html (web page, 27 bytes). You tap Send in WhatsApp.",
        expect.objectContaining({
          action: "message",
          number: "+91 98200 12345",
          file: "/cache/artifacts/outbox/x/Fighter-jet-parts.html",
          fileName: "Fighter-jet-parts.html",
        }),
      );
      expect(authorizePhoneAction).toHaveBeenCalledWith(
        expect.objectContaining({ file: "Fighter-jet-parts.html (web page, 27 bytes)" }),
      );
      expect((authorizePhoneAction.mock.calls[0] as unknown[])[0]).not.toHaveProperty("text");
      expect(res).toMatchObject({
        ok: true,
        data: { attached: "Fighter-jet-parts.html", sent: false },
      });
      expect(res.summary).toMatch(/isn't sent yet/);
    });

    it("sends a document as a page any phone opens, found by its title too", async () => {
      await made();
      const { deps, saveAttachment } = filed();
      await dispatch(
        { type: "message", to: "mom", text: "for you", file: "how a fighter jet works" },
        deps,
      );
      const [name, content] = saveAttachment.mock.calls[0]!;
      expect(name).toBe("How-a-fighter-jet-works.html");
      expect(content).toMatch(/^<!DOCTYPE html>/);
      expect(content).toContain("<strong>pushes</strong>");
    });

    it("refuses what JARVIS didn't make before anyone is looked up", async () => {
      const { deps, direct, saveAttachment } = filed();
      const res = await dispatch(
        { type: "message", to: "mom", text: "", file: "holiday photo" },
        deps,
      );
      expect(res).toMatchObject({ ok: false, error: "file_not_found" });
      expect(res.summary).toMatch(/nothing was sent/);
      expect(direct.resolveContact).not.toHaveBeenCalled();
      expect(saveAttachment).not.toHaveBeenCalled();
    });

    it("attaches on WhatsApp only, and only where a file can be written", async () => {
      await made();
      const sms = filed();
      expect(
        await dispatch(
          { type: "message", to: "mom", text: "", file: "jetpage1", app: "sms" },
          sms.deps,
        ),
      ).toMatchObject({ ok: false, error: "unsupported" });
      const noNative = commDeps({});
      expect(
        await dispatch({ type: "message", to: "mom", text: "", file: "jetpage1" }, noNative.deps),
      ).toMatchObject({ ok: false, error: "capability_unavailable" });
      expect(noNative.direct.message).not.toHaveBeenCalled();
    });

    it("a no leaves nothing attached", async () => {
      await made();
      const { deps } = filed("deny");
      deps.platform.direct.decisions!.answer = vi.fn(async () => ({
        ok: true,
        summary: "Cancelled.",
      }));
      const res = await dispatch({ type: "message", to: "mom", text: "", file: "jetpage1" }, deps);
      expect(res).toMatchObject({ ok: false, error: "approval_denied" });
      expect(res.data).toBeUndefined();
    });
  });

  describe("photos the user picks (send my holiday photos on WhatsApp)", () => {
    const picked = {
      ok: true as const,
      path: "/cache/artifacts/outbox/7f3a",
      label: "3 photos",
      count: 3,
      bytes: 4_404_019,
      names: ["IMG_2041.jpg", "IMG_2042.jpg", "IMG_2050.jpg"],
    };
    function picking(
      pick: unknown = picked,
      decision: "allow" | "deny" = "allow",
      lookup?: unknown,
    ) {
      const base = commDeps({ decision, lookup });
      const pickMedia = vi.fn(async () => pick);
      const decisions = {
        open: vi.fn(async () => "d1"),
        answer: vi.fn(async (_id: string, answer: string) =>
          answer === "send"
            ? {
                ok: true,
                summary:
                  "I opened WhatsApp with 3 photos attached for Mom. It isn't sent yet: check it's Mom's chat and tap Send.",
              }
            : { ok: true, summary: "Cancelled." },
        ),
        status: vi.fn(async () => null),
      };
      Object.assign(base.direct, { pickMedia, decisions });
      return { ...base, pickMedia, decisions };
    }
    const ask = { type: "message", to: "mom", text: "", pickPhotos: true };

    it("opens the picker once the person is known, then asks about exactly what was picked", async () => {
      const { deps, direct, pickMedia, decisions, authorizePhoneAction } = picking();
      const res = await dispatch(ask, deps);
      expect(direct.resolveContact.mock.invocationCallOrder[0]).toBeLessThan(
        pickMedia.mock.invocationCallOrder[0]!,
      );
      expect(decisions.open).toHaveBeenCalledWith(
        "message",
        "Send 3 photos to Mom (+91 98200 12345) on WhatsApp?",
        "3 photos (4.2 MB): IMG_2041.jpg, IMG_2042.jpg, IMG_2050.jpg. You tap Send in WhatsApp.",
        expect.objectContaining({
          action: "message",
          text: "",
          file: "/cache/artifacts/outbox/7f3a",
          fileName: "3 photos",
        }),
      );
      expect(authorizePhoneAction).toHaveBeenCalledWith(
        expect.objectContaining({
          file: "3 photos (4.2 MB): IMG_2041.jpg, IMG_2042.jpg, IMG_2050.jpg",
        }),
      );
      // Attached for the user's own tap on Send: never "sent" (rule 3).
      expect(res).toMatchObject({ ok: true, data: { attached: "3 photos", sent: false } });
      expect(res.summary).toMatch(/isn't sent yet/);
    });

    it("sends nothing when the picker is closed or left empty", async () => {
      const { deps, decisions, authorizePhoneAction } = picking({
        ok: false,
        summary: "No photos were picked, so nothing was attached or sent.",
        error: "nothing_picked",
      });
      const res = await dispatch(ask, deps);
      expect(res).toMatchObject({ ok: false, error: "approval_denied" });
      expect(res.summary).toMatch(/No photos were picked/);
      expect(decisions.open).not.toHaveBeenCalled();
      expect(authorizePhoneAction).not.toHaveBeenCalled();
    });

    it("says why when the picker couldn't open", async () => {
      const { deps } = picking({
        ok: false,
        summary: "Open JARVIS to pick the photos: nothing was attached or sent.",
        error: "needs_foreground",
      });
      expect(await dispatch(ask, deps)).toMatchObject({
        ok: false,
        error: "needs_foreground",
        summary: "Open JARVIS to pick the photos: nothing was attached or sent.",
      });
    });

    it("a no on the card leaves nothing attached", async () => {
      const { deps } = picking(picked, "deny");
      const res = await dispatch(ask, deps);
      expect(res).toMatchObject({ ok: false, error: "approval_denied" });
      expect(res.data).toBeUndefined();
    });

    it("picks on WhatsApp only, and only where there is a picker", async () => {
      const sms = picking();
      expect(await dispatch({ ...ask, app: "sms" }, sms.deps)).toMatchObject({
        ok: false,
        error: "unsupported",
      });
      expect(sms.pickMedia).not.toHaveBeenCalled();
      expect(sms.direct.resolveContact).not.toHaveBeenCalled();
      const noPicker = commDeps({});
      expect(await dispatch(ask, noPicker.deps)).toMatchObject({
        ok: false,
        error: "capability_unavailable",
      });
      expect(noPicker.direct.message).not.toHaveBeenCalled();
    });

    it("an unknown person stops before the picker opens", async () => {
      const { deps, pickMedia } = picking(picked, "allow", {
        ok: false,
        summary: "I couldn't find Mom in your contacts.",
        error: "not_found",
      });
      expect(await dispatch(ask, deps)).toMatchObject({ ok: false, error: "not_found" });
      expect(pickMedia).not.toHaveBeenCalled();
    });

    it("leaves words out, as for a file", async () => {
      const { deps, decisions } = picking();
      const res = await dispatch({ ...ask, text: "From the trip" }, deps);
      expect(decisions.open).toHaveBeenCalledWith(
        "message",
        expect.any(String),
        expect.any(String),
        expect.objectContaining({ text: "" }),
      );
      expect(res.note).toMatch(/left out/);
    });

    it("lists a long pick by its first names and how many more", async () => {
      const names = Array.from({ length: 8 }, (_, i) => `IMG_${i + 1}.jpg`);
      const { deps, authorizePhoneAction } = picking({
        ...picked,
        label: "8 photos",
        count: 8,
        names,
      });
      await dispatch(ask, deps);
      expect(authorizePhoneAction).toHaveBeenCalledWith(
        expect.objectContaining({
          file: "8 photos (4.2 MB): IMG_1.jpg, IMG_2.jpg, IMG_3.jpg, IMG_4.jpg, IMG_5.jpg and 3 more",
        }),
      );
    });
  });

  describe("with the native decision router (F4)", () => {
    function routed(
      decision: "allow" | "deny" | "unanswered" | "elsewhere",
      answer: Record<string, unknown> = { ok: true, summary: "Sent to Mom on WhatsApp." },
      status: Record<string, unknown> | null = null,
    ) {
      const made = commDeps({ decision: decision as "allow" });
      const decisions = {
        open: vi.fn(async () => "d1"),
        answer: vi.fn(async () => answer),
        status: vi.fn(async () => status),
      };
      (made.direct as Record<string, unknown>).decisions = decisions;
      return { ...made, decisions };
    }

    it("opens exactly the approved send natively, and native runs it on the card's yes", async () => {
      const { deps, direct, decisions, authorizePhoneAction } = routed("allow");
      const res = await dispatch({ type: "message", to: "mom", text: "on my way" }, deps);
      expect(decisions.open).toHaveBeenCalledWith(
        "message",
        "Send to Mom (+91 98200 12345) on WhatsApp?",
        "on my way",
        expect.objectContaining({
          action: "message",
          number: "+91 98200 12345",
          text: "on my way",
        }),
      );
      expect(authorizePhoneAction).toHaveBeenCalledWith(
        expect.objectContaining({ decisionId: "d1" }),
      );
      expect(decisions.answer).toHaveBeenCalledWith("d1", "send");
      // One send, natively: never comm_action beside it.
      expect(direct.message).not.toHaveBeenCalled();
      expect(res).toEqual({ ok: true, summary: "Sent to Mom on WhatsApp." });
    });

    it("cancels the native decision on the card's no", async () => {
      const { deps, decisions } = routed("deny", { ok: true, summary: "Cancelled." });
      const res = await dispatch({ type: "message", to: "mom", text: "hi" }, deps);
      expect(decisions.answer).toHaveBeenCalledWith("d1", "cancel");
      expect(res).toMatchObject({ ok: false, error: "approval_denied" });
    });

    it("parks an unanswered card on its notification instead of refusing", async () => {
      const { deps, decisions, direct } = routed("unanswered");
      const res = await dispatch({ type: "message", to: "mom", text: "hi" }, deps);
      expect(res).toMatchObject({ ok: false, error: "approval_parked" });
      expect(res.summary).toMatch(/2 hours/);
      expect(decisions.answer).not.toHaveBeenCalled();
      expect(direct.message).not.toHaveBeenCalled();
      expect(agentResult(res).status).toBe("blocked");
    });

    it("reports what the notification's answer did, on the row's own word", async () => {
      const done = { state: "done", ok: true, summary: "Sent to Mom on WhatsApp.", payload: {} };
      const { deps, decisions } = routed("elsewhere", {}, done);
      const res = await dispatch({ type: "message", to: "mom", text: "hi" }, deps);
      expect(decisions.answer).not.toHaveBeenCalled();
      expect(res).toEqual({ ok: true, summary: "Sent to Mom on WhatsApp." });

      const failed = routed(
        "elsewhere",
        {},
        { state: "failed", ok: false, summary: "WhatsApp didn't open.", payload: {} },
      );
      expect(await dispatch({ type: "message", to: "mom", text: "hi" }, failed.deps)).toMatchObject(
        {
          ok: false,
          summary: "WhatsApp didn't open.",
        },
      );
    });

    // DirectActions.call can't see a call start while another is on, nor behind a SIM chooser.
    it("an approved send or call the phone couldn't confirm is unknown, not failed", async () => {
      const view = { state: "unverified", ok: false, summary: "Check the phone.", payload: {} };
      for (const args of [
        { type: "call", to: "mom" },
        { type: "message", to: "mom", text: "hi" },
      ] as const) {
        for (const made of [
          routed("elsewhere", {}, view),
          routed("allow", { ok: false, error: "already_unverified", decision: view }),
        ]) {
          const res = await dispatch({ ...args }, made.deps);
          expect(res).toEqual({
            ok: false,
            summary: "Check the phone.",
            error: "native_outcome_unknown",
          });
          // What stops the turn from doing it a second time (calls.ts).
          expect(agentResult(res).status).toBe("unverified");
        }
      }
    });

    it("a card answered second takes the first answer's outcome", async () => {
      const { deps } = routed("allow", {
        ok: false,
        error: "already_declined",
        decision: { state: "declined", ok: false, summary: "", payload: {} },
      });
      expect(await dispatch({ type: "message", to: "mom", text: "hi" }, deps)).toMatchObject({
        ok: false,
        error: "approval_denied",
      });
    });
  });

  it("looks the person up, asks about exactly that person and text, then sends", async () => {
    const { deps, direct, authorizePhoneAction } = commDeps({});
    const res = await dispatch(
      { type: "message", to: "mom", text: "on my way", app: "whatsapp" },
      deps,
    );
    expect(direct.resolveContact).toHaveBeenCalledWith("mom", "whatsapp");
    expect(authorizePhoneAction).toHaveBeenCalledWith(
      expect.objectContaining({
        risk: "R2",
        action: "message",
        target: "Mom (+91 98200 12345) on WhatsApp",
        reason: "send “on my way” to Mom (+91 98200 12345) on WhatsApp",
      }),
    );
    expect(direct.message).toHaveBeenCalledWith(target, "on my way");
    expect(res).toEqual({ ok: true, summary: "Sent to Mom on WhatsApp." });
  });

  it("says a person found only through WhatsApp's search has no number", async () => {
    const waOnly = { name: "Rahul Gym", number: "", route: "search", app: "whatsapp" };
    const { deps, direct, authorizePhoneAction } = commDeps({
      lookup: { ok: true, target: waOnly },
    });
    await dispatch({ type: "message", to: "rahul gym", text: "running late" }, deps);
    expect(authorizePhoneAction).toHaveBeenCalledWith(
      expect.objectContaining({
        target: "Rahul Gym (as saved in WhatsApp, no number) on WhatsApp",
      }),
    );
    expect(direct.message).toHaveBeenCalledWith(waOnly, "running late");
  });

  it("sends nothing when the user denies", async () => {
    const { deps, direct } = commDeps({ decision: "deny" });
    const res = await dispatch({ type: "message", to: "mom", text: "hi" }, deps);
    expect(direct.message).not.toHaveBeenCalled();
    expect(res).toMatchObject({ ok: false, error: "approval_denied" });
  });

  it("refuses outright when there is no way to ask", async () => {
    const { deps, direct } = commDeps({ noApprover: true });
    const res = await dispatch({ type: "call", to: "dad" }, deps);
    expect(direct.call).not.toHaveBeenCalled();
    expect(res).toMatchObject({ ok: false, error: "approval_unavailable" });
  });

  it("passes an ambiguous lookup back as a question, without asking to send", async () => {
    const lookup = {
      ok: false,
      summary: 'More than one contact matches "Rahul": Rahul M, Rahul S. Which one?',
      error: "ambiguous",
    };
    const { deps, direct, authorizePhoneAction } = commDeps({ lookup });
    const res = await dispatch({ type: "message", to: "Rahul", text: "hi" }, deps);
    expect(authorizePhoneAction).not.toHaveBeenCalled();
    expect(direct.message).not.toHaveBeenCalled();
    expect(res).toEqual({ ok: false, summary: lookup.summary, error: "ambiguous" });
  });

  it("calls through the phone app with the approved target", async () => {
    const { deps, direct, authorizePhoneAction } = commDeps({});
    await dispatch({ type: "call", to: "mom" }, deps);
    expect(direct.resolveContact).toHaveBeenCalledWith("mom", "phone");
    expect(authorizePhoneAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "call", reason: "call Mom (+91 98200 12345)" }),
    );
    expect(direct.call).toHaveBeenCalledWith(target, false);
  });

  it("places a WhatsApp video call, saying so in the approval", async () => {
    const { deps, direct, authorizePhoneAction } = commDeps({});
    await dispatch({ type: "call", to: "mom", app: "whatsapp", video: true }, deps);
    expect(direct.resolveContact).toHaveBeenCalledWith("mom", "whatsapp");
    expect(authorizePhoneAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "call",
        reason: "video call Mom (+91 98200 12345) on WhatsApp",
      }),
    );
    expect(direct.call).toHaveBeenCalledWith(target, true);
  });

  describe("which of two contacts was meant", () => {
    const names = ["Priya Shah", "Priya Mehta"];
    const person = (name: string) => ({
      name,
      number: "+91 90000 00001",
      route: "chat",
      app: "whatsapp",
    });
    // "priya" matches both; a full name matches one.
    const lookup = async (to: string) =>
      to.trim().toLowerCase() === "priya"
        ? {
            ok: false,
            error: "ambiguous",
            summary: `More than one contact matches "${to}": Priya Shah, Priya Mehta. Which one?`,
            names,
          }
        : { ok: true, target: person(to) };

    function setup(decision: "allow" | "deny" | "unanswered" = "allow") {
      const made = commDeps({ decision });
      made.direct.resolveContact.mockImplementation(lookup as never);
      return made;
    }

    it("asks the first time, then offers the answer first, still through approval", async () => {
      forgetContactChoice("priya");
      const first = setup();
      const asked = await dispatch({ type: "message", to: "priya", text: "hi" }, first.deps);
      expect(asked).toMatchObject({ ok: false, error: "ambiguous" });
      expect(first.authorizePhoneAction).not.toHaveBeenCalled();
      // The user answers "Priya Shah", and that message goes through.
      await dispatch({ type: "message", to: "Priya Shah", text: "hi" }, first.deps);
      expect(listContactChoices()).toMatchObject([{ key: "priya", name: "Priya Shah" }]);

      const next = setup();
      const res = await dispatch({ type: "message", to: "Priya", text: "running late" }, next.deps);
      expect(next.direct.resolveContact).toHaveBeenNthCalledWith(1, "Priya", "whatsapp");
      expect(next.direct.resolveContact).toHaveBeenNthCalledWith(2, "Priya Shah", "whatsapp");
      expect(next.authorizePhoneAction).toHaveBeenCalledWith(
        expect.objectContaining({
          target: "Priya Shah (+91 90000 00001) on WhatsApp",
          reason:
            "send “running late” to Priya Shah (+91 90000 00001) on WhatsApp, as before for “Priya”",
        }),
      );
      expect(next.direct.message).toHaveBeenCalledWith(person("Priya Shah"), "running late");
      expect(res.ok).toBe(true);
    });

    it("forgets the answer when its approval is declined", async () => {
      forgetContactChoice("priya");
      const first = setup();
      await dispatch({ type: "message", to: "priya", text: "hi" }, first.deps);
      await dispatch({ type: "call", to: "Priya Mehta", app: "whatsapp" }, first.deps);
      expect(listContactChoices()).toMatchObject([{ key: "priya", name: "Priya Mehta" }]);

      const declined = setup("deny");
      const res = await dispatch({ type: "message", to: "priya", text: "hi" }, declined.deps);
      expect(res).toMatchObject({ ok: false, error: "approval_denied" });
      expect(res.summary).toMatch(/won't assume “priya” means Priya Mehta/);
      expect(declined.direct.message).not.toHaveBeenCalled();
      expect(listContactChoices()).toEqual([]);

      const again = setup();
      expect(
        await dispatch({ type: "message", to: "priya", text: "hi" }, again.deps),
      ).toMatchObject({
        ok: false,
        error: "ambiguous",
      });
    });

    it("keeps the answer, and says no answer came, when the approval goes unanswered", async () => {
      forgetContactChoice("priya");
      const first = setup();
      await dispatch({ type: "message", to: "priya", text: "hi" }, first.deps);
      await dispatch({ type: "message", to: "Priya Shah", text: "hi" }, first.deps);

      const unanswered = setup("unanswered");
      const res = await dispatch({ type: "message", to: "priya", text: "hi" }, unanswered.deps);
      expect(res).toMatchObject({ ok: false, error: "approval_unanswered" });
      expect(res.summary).toMatch(/didn't answer in time/);
      expect(res.summary).not.toMatch(/approve/);
      // Blocked, not failed: Tasks shows it under Needs you.
      expect(agentResult(res).status).toBe("blocked");
      expect(unanswered.direct.message).not.toHaveBeenCalled();
      expect(listContactChoices()).toMatchObject([{ key: "priya", name: "Priya Shah" }]);
    });

    describe("asked as a choice (“Which Priya?”, F4 question decision)", () => {
      function chooser(
        answer: { pick: number } | "cancel" | "unanswered" | "elsewhere",
        decision: "allow" | "deny" = "allow",
      ) {
        const made = setup(decision);
        const askPhoneChoice = vi.fn(async () => answer);
        Object.assign(made.deps, { askPhoneChoice });
        return { ...made, askPhoneChoice };
      }
      function routedChooser(
        answer: { pick: number } | "cancel" | "unanswered" | "elsewhere",
        reply: Record<string, unknown>,
        status: Record<string, unknown> | null = null,
      ) {
        const made = chooser(answer);
        const decisions = {
          open: vi.fn(async (kind: string) => (kind === "question" ? "q1" : "d1")),
          answer: vi.fn(async (id: string) =>
            id === "q1" ? reply : { ok: true, summary: "Sent to Priya on WhatsApp." },
          ),
          status: vi.fn(async () => status),
        };
        (made.direct as Record<string, unknown>).decisions = decisions;
        return { ...made, decisions };
      }
      const answered = (choice: string) => ({ state: "answered", choice });

      it("asks which one with a button per person, then approves that person as usual", async () => {
        forgetContactChoice("priya");
        const { deps, direct, askPhoneChoice, authorizePhoneAction } = chooser({ pick: 1 });
        const res = await dispatch({ type: "message", to: "priya", text: "on my way" }, deps);
        expect(askPhoneChoice).toHaveBeenCalledWith({
          question: "Which Priya?",
          options: names,
          detail: "Message: “on my way”",
        });
        expect(direct.resolveContact).toHaveBeenNthCalledWith(2, "Priya Mehta", "whatsapp");
        // The pick sends nothing: the send still has its own yes.
        expect(authorizePhoneAction).toHaveBeenCalledWith(
          expect.objectContaining({ target: "Priya Mehta (+91 90000 00001) on WhatsApp" }),
        );
        expect(direct.message).toHaveBeenCalledWith(person("Priya Mehta"), "on my way");
        expect(res.ok).toBe(true);
        // …and the answer is offered first next time.
        expect(listContactChoices()).toMatchObject([{ key: "priya", name: "Priya Mehta" }]);
      });

      it("sends nothing and asks nothing more when the choice is cancelled", async () => {
        forgetContactChoice("priya");
        const { deps, direct, authorizePhoneAction } = chooser("cancel");
        const res = await dispatch({ type: "call", to: "priya", app: "whatsapp" }, deps);
        expect(res).toMatchObject({ ok: false, error: "approval_denied" });
        expect(res.summary).toMatch(/won't call anyone/);
        expect(authorizePhoneAction).not.toHaveBeenCalled();
        expect(direct.call).not.toHaveBeenCalled();
      });

      it("hands the question back to the model when nobody answered and there's no notification", async () => {
        forgetContactChoice("priya");
        const { deps, direct } = chooser("unanswered");
        const res = await dispatch({ type: "message", to: "priya", text: "hi" }, deps);
        expect(res).toMatchObject({ ok: false, error: "ambiguous" });
        expect(direct.message).not.toHaveBeenCalled();
      });

      it("opens the same question natively, with the job a late pick may carry on", async () => {
        forgetContactChoice("priya");
        const { deps, decisions, direct } = routedChooser(
          { pick: 0 },
          { ok: true, summary: "Priya Shah", decision: answered("Priya Shah") },
        );
        const res = await dispatch({ type: "message", to: "priya", text: "on my way" }, deps);
        expect(decisions.open).toHaveBeenNthCalledWith(
          1,
          "question",
          "Which Priya?",
          "Priya Shah or Priya Mehta\nMessage: “on my way”",
          {
            action: "question",
            query: "priya",
            options: names,
            then: { action: "message", app: "whatsapp", text: "on my way", video: false },
          },
        );
        expect(decisions.answer).toHaveBeenNthCalledWith(1, "q1", "pick:0");
        // Then the usual Send / Cancel decision for exactly that person.
        expect(decisions.open).toHaveBeenNthCalledWith(
          2,
          "message",
          "Send to Priya Shah (+91 90000 00001) on WhatsApp?",
          "on my way",
          expect.objectContaining({ name: "Priya Shah", text: "on my way" }),
        );
        expect(decisions.answer).toHaveBeenNthCalledWith(2, "d1", "send");
        expect(direct.message).not.toHaveBeenCalled();
        expect(res.ok).toBe(true);
      });

      it("goes with the notification's pick when it was answered first", async () => {
        forgetContactChoice("priya");
        const first = routedChooser(
          { pick: 1 },
          { ok: false, error: "already_answered", decision: answered("Priya Shah") },
        );
        await dispatch({ type: "message", to: "priya", text: "hi" }, first.deps);
        expect(first.direct.resolveContact).toHaveBeenNthCalledWith(2, "Priya Shah", "whatsapp");

        forgetContactChoice("priya");
        const elsewhere = routedChooser("elsewhere", {}, answered("Priya Mehta"));
        await dispatch({ type: "message", to: "priya", text: "hi" }, elsewhere.deps);
        expect(elsewhere.decisions.status).toHaveBeenCalledWith("q1");
        expect(elsewhere.direct.resolveContact).toHaveBeenNthCalledWith(
          2,
          "Priya Mehta",
          "whatsapp",
        );
      });

      it("parks an unanswered question on its notification instead of dropping the job", async () => {
        forgetContactChoice("priya");
        const { deps, decisions, authorizePhoneAction } = routedChooser("unanswered", {
          ok: true,
          summary: "Parked.",
        });
        const res = await dispatch({ type: "message", to: "priya", text: "hi" }, deps);
        expect(decisions.answer).toHaveBeenCalledWith("q1", "park");
        expect(res).toMatchObject({ ok: false, error: "question_parked" });
        expect(res.summary).toMatch(/Which Priya, sir: Priya Shah or Priya Mehta\?/);
        expect(res.summary).toMatch(/approve the message/);
        expect(authorizePhoneAction).not.toHaveBeenCalled();
      });

      it("a file never rides along on a parked question", async () => {
        forgetContactChoice("priya");
        const now = Date.now();
        await saveArtifact({
          id: "jetpage2",
          title: "Jet two",
          kind: "page",
          content: "<!DOCTYPE html><h1>Jet</h1>",
          created: now,
          updated: now,
        });
        const { deps, decisions } = routedChooser("unanswered", { ok: true, summary: "Parked." });
        const res = await dispatch({ type: "message", to: "priya", file: "jetpage2" }, deps);
        expect((decisions.open.mock.calls[0] as unknown[])[3]).not.toHaveProperty("then");
        expect(res.summary).toMatch(/then ask me again/);
      });
    });

    it("learns nothing from a send that didn't go through", async () => {
      forgetContactChoice("priya");
      const first = setup();
      first.direct.message.mockResolvedValueOnce({ ok: false, summary: "WhatsApp didn't open." });
      await dispatch({ type: "message", to: "priya", text: "hi" }, first.deps);
      await dispatch({ type: "message", to: "Priya Shah", text: "hi" }, first.deps);
      expect(listContactChoices()).toEqual([]);
    });
  });

  it("asks for what's missing before touching the phone", async () => {
    const { deps, direct } = commDeps({});
    expect((await dispatch({ type: "message", to: "mom", text: " " }, deps)).ok).toBe(false);
    expect((await dispatch({ type: "call", to: "" }, deps)).ok).toBe(false);
    expect(direct.resolveContact).not.toHaveBeenCalled();
  });

  it("treats a brightness call with no level as auto, never 0%", async () => {
    const { deps, direct } = commDeps({});
    await dispatch({ type: "device", do: "brightness" }, deps);
    expect(direct.device).toHaveBeenCalledWith({ action: "brightness", value: -1 });
    await dispatch({ type: "device", do: "Flashlight_On" }, deps);
    expect(direct.device).toHaveBeenLastCalledWith({ action: "flashlight_on", value: 0 });
  });
});

describe("wake_pc", () => {
  it("goes to the PC link's wake, and says so when no PC is paired", async () => {
    const wake = vi.fn(async () => ({ ok: true, summary: "Woke the PC — it's connected now." }));
    const remote = { runTask: vi.fn(), wake };
    const deps = { ...makeDeps(undefined), remote };
    await expect(dispatch({ type: "wake_pc" }, deps)).resolves.toMatchObject({ ok: true });
    expect(wake).toHaveBeenCalledOnce();
    await expect(dispatch({ type: "wake_pc" }, makeDeps(undefined))).resolves.toMatchObject({
      ok: false,
      summary: "No PC is paired yet.",
    });
  });
});

describe("pc_task hand-off cards", () => {
  it("shows the phone asking a PC agent mid-turn and what it hands back", async () => {
    const runTask = vi.fn(async () => ({
      ok: true,
      summary: "₹4,210 on IndiGo.",
      data: { findings: ["6E 5321, Fri 06:10 (google.com/flights)"] },
    }));
    const said: unknown[] = [];
    const deps = {
      ...makeDeps(undefined),
      remote: { runTask },
      onAgentEvent: (ev: { event: string; data?: unknown }) => said.push(ev),
    };
    await dispatch({ type: "pc_task", goal: "find the cheapest flight", kind: "research" }, deps);
    expect(said).toEqual([
      {
        event: "agent_message",
        data: {
          from: "phone",
          to: "research",
          kind: "ask",
          text: "find the cheapest flight",
          items: [],
        },
      },
      {
        event: "agent_message",
        data: {
          from: "research",
          to: "phone",
          kind: "answer",
          text: "₹4,210 on IndiGo.",
          items: ["6E 5321, Fri 06:10 (google.com/flights)"],
        },
      },
    ]);
  });

  it("a picked PC agent just gets the request — its result is the reply", async () => {
    const said: { event: string; data?: Record<string, unknown> }[] = [];
    const deps = {
      ...makeDeps(undefined),
      remote: { runTask: vi.fn(async () => ({ ok: true, summary: "Done." })) },
      onAgentEvent: (ev: { event: string; data?: Record<string, unknown> }) => said.push(ev),
    };
    await dispatch({ type: "pc_task", goal: "open Notepad", kind: "computer", picked: true }, deps);
    expect(said.map((e) => [e.data?.from, e.data?.to, e.data?.kind])).toEqual([
      ["phone", "desktop", "handover"],
    ]);
  });
});

describe("the HUD's power sheet", () => {
  const run = async (command: string) => {
    const deps = makeDeps(undefined);
    const device = vi.fn(async () => ({ ok: true, summary: "done" }));
    const control = vi.fn(async () => ({ ok: true, summary: "opened" }));
    (deps.platform as unknown as Record<string, unknown>).direct = { device };
    (deps.platform as unknown as Record<string, unknown>).system = { control };
    const reply = await dispatch({ type: "power", command }, deps);
    return { reply, device, control };
  };

  it("mutes media rather than opening Android settings", async () => {
    const { device, control } = await run("mute");
    expect(device).toHaveBeenCalledWith(expect.objectContaining({ action: "mute" }));
    expect(control).not.toHaveBeenCalled();
  });

  it("locks, refuses what Android can't do, and opens nothing for an unknown code", async () => {
    expect((await run("lock")).device).toHaveBeenCalledWith({ action: "lock_screen" });
    for (const code of ["sleep", "shutdown", "blocklist"]) {
      const { reply, device, control } = await run(code);
      expect(reply.ok, code).toBe(false);
      expect(device).not.toHaveBeenCalled();
      expect(control).not.toHaveBeenCalled();
    }
  });
});

describe("a phone task's declared consequence", () => {
  const start = async (consequence: unknown) => {
    const deps = makeDeps(undefined);
    const operatorStart = vi.fn(async () => ({ ok: false, summary: "stop here", error: "test" }));
    const beginTask = vi.fn(async () => ({ ok: true, summary: "Journaled." }));
    deps.platform.phone = {
      isEnabled: async () => true,
      beginTask,
      operatorStart,
      finishTask: vi.fn(async () => ({ ok: true, summary: "" })),
      operatorStatus: vi.fn(),
    } as unknown as Platform["phone"];
    await dispatch({ type: "phone_task", goal: "message Priya hi", consequence }, deps);
    return { operatorStart, beginTask };
  };

  it("reaches native, which never goes below it", async () => {
    const { operatorStart, beginTask } = await start("external");
    expect(operatorStart).toHaveBeenCalledWith(
      expect.objectContaining({ consequence: "external" }),
    );
    expect(beginTask).toHaveBeenCalledWith(
      expect.objectContaining({ consequence: "external", risk: "" }),
    );
  });

  it("goes as blank when it isn't one of the four, so native asks first", async () => {
    for (const value of ["sends a message", undefined]) {
      const { operatorStart } = await start(value);
      expect(operatorStart).toHaveBeenCalledWith(expect.objectContaining({ consequence: "" }));
    }
  });
});

describe("a phone task's up-front consent", () => {
  it("never starts on an unanswered prompt, and says no answer came", async () => {
    const deps = makeDeps(undefined);
    const operatorStart = vi.fn(async () => ({
      ok: false,
      needsConsent: true,
      summary: "Needs consent.",
    }));
    const finishTask = vi.fn(async () => ({ ok: true, summary: "" }));
    deps.platform.phone = {
      isEnabled: async () => true,
      beginTask: async () => ({ ok: true, summary: "Journaled." }),
      operatorStart,
      finishTask,
      operatorStatus: vi.fn(),
    } as unknown as Platform["phone"];
    deps.authorizePhoneAction = vi.fn(async () => "unanswered" as const);
    const res = await dispatch({ type: "phone_task", goal: "message Priya hi" }, deps);
    expect(res).toMatchObject({ ok: false, error: "approval_unanswered" });
    expect(res.summary).toMatch(/didn't answer in time/);
    expect(operatorStart).toHaveBeenCalledOnce();
    expect(operatorStart).toHaveBeenCalledWith(expect.objectContaining({ consent: false }));
    expect(finishTask).toHaveBeenCalledWith(expect.any(String), "failed", res.summary);
  });
});

describe("pressing a notification's button", () => {
  function pressDeps(reply: { ok: boolean; summary: string; error?: string }) {
    const direct = { pressNotification: vi.fn(async () => reply) };
    const deps = {
      platform: { direct } as unknown as Platform,
      config: { tier: "groq", model: "m", keys: { groq: ["k"] } },
    } as unknown as DispatchDeps;
    return { deps, direct };
  }
  const spec = {
    type: "notification_act",
    action: "mark_read",
    app: "WhatsApp",
    from: "Class group",
    all: false,
  };

  it("presses the one button the call names, on the notification it names", async () => {
    const { deps, direct } = pressDeps({
      ok: true,
      summary: "Marked as read: Class group (WhatsApp).",
    });
    const res = await dispatch(spec, deps);
    expect(direct.pressNotification).toHaveBeenCalledWith(
      "mark_read",
      "WhatsApp",
      "Class group",
      false,
    );
    expect(agentResult(res, "", spec.type).status).toBe("succeeded");
  });

  it("a press the app never answered is an outcome unknown, not a failure to retry", async () => {
    const { deps } = pressDeps({
      ok: false,
      summary: "I pressed Mark as read on Class group (WhatsApp), but the app didn't confirm it.",
      error: "unverified_press",
    });
    expect(agentResult(await dispatch(spec, deps), "", spec.type).status).toBe("unverified");
  });
});

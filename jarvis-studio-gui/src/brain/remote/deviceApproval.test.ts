import { describe, expect, it, vi } from "vitest";
import { approveDeviceAct, type DeviceAct } from "./deviceApproval";
import type { DecisionRouter, DecisionView } from "../platform";

const ACT: DeviceAct = {
  target: "pc",
  act: "handoff_url",
  title: "Open this on your PC?",
  body: "https://example.com/circular.pdf",
  reason: "open https://example.com/circular.pdf in your PC's browser",
  targetLabel: "your PC",
};

function view(state: DecisionView["state"], ok = false): DecisionView {
  return {
    id: "d1",
    kind: "device",
    title: ACT.title,
    body: ACT.body,
    state,
    answeredBy: "notification",
    expiresAt: 0,
    ok,
    summary: "",
    payload: {},
  };
}

function router(over: Partial<DecisionRouter> = {}): DecisionRouter {
  return {
    open: vi.fn(async () => "d1"),
    answer: vi.fn(async (_id: string, a: string) => ({
      ok: true,
      summary: a === "send" ? "Approved." : "Cancelled.",
      decision: view(a === "send" ? "done" : "declined", a === "send"),
    })),
    status: vi.fn(async () => view("open")),
    ...over,
  };
}

const deps = (r: DecisionRouter | undefined, card?: (req: unknown) => Promise<string>) =>
  ({
    platform: { direct: r ? { decisions: r } : undefined },
    authorizePhoneAction: card,
  }) as unknown as Parameters<typeof approveDeviceAct>[0];

describe("approveDeviceAct", () => {
  it("asks on the card and the notification, and records the card's yes", async () => {
    const r = router();
    const card = vi.fn(async (_request: unknown) => "allow");
    expect(await approveDeviceAct(deps(r, card), ACT)).toEqual({ ok: true });
    expect(r.open).toHaveBeenCalledWith("device", ACT.title, ACT.body, {
      action: "device",
      target: "pc",
      act: "handoff_url",
    });
    expect((card.mock.calls[0] as unknown[])[0]).toMatchObject({
      action: "device:handoff_url",
      decisionId: "d1",
      risk: "R2",
    });
    expect(r.answer).toHaveBeenCalledWith("d1", "send");
  });

  it("a no on the card is a no", async () => {
    const r = router();
    const res = await approveDeviceAct(
      deps(r, async () => "deny"),
      ACT,
    );
    expect(res).toMatchObject({ ok: false, result: { error: "approval_denied" } });
    expect(r.answer).toHaveBeenCalledWith("d1", "cancel");
  });

  it("an answer on the notification decides when it came first", async () => {
    const yes = router({ status: vi.fn(async () => view("done", true)) });
    expect(
      await approveDeviceAct(
        deps(yes, async () => "elsewhere"),
        ACT,
      ),
    ).toEqual({ ok: true });
    const no = router({ status: vi.fn(async () => view("declined")) });
    expect(
      (
        await approveDeviceAct(
          deps(no, async () => "elsewhere"),
          ACT,
        )
      ).ok,
    ).toBe(false);
  });

  it("no answer cancels the decision, never runs it later", async () => {
    const r = router();
    const res = await approveDeviceAct(
      deps(r, async () => "unanswered"),
      ACT,
    );
    expect(res).toMatchObject({ ok: false, result: { error: "approval_unanswered" } });
    expect(r.answer).toHaveBeenCalledWith("d1", "cancel");
  });

  it("without a card it waits on the notification", async () => {
    let t = 0;
    const states = [view("open"), view("open"), view("done", true)];
    const r = router({ status: vi.fn(async () => states.shift() ?? view("open")) });
    const res = await approveDeviceAct(deps(r), ACT, {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
    });
    expect(res).toEqual({ ok: true });
  });

  it("gives up after the wait and cancels", async () => {
    let t = 0;
    const r = router();
    const res = await approveDeviceAct(deps(r), ACT, {
      waitMs: 3_000,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
    });
    expect(res.ok).toBe(false);
    expect(r.answer).toHaveBeenCalledWith("d1", "cancel");
  });

  it("with neither a card nor a router nothing is approved", async () => {
    const res = await approveDeviceAct(deps(undefined), ACT);
    expect(res).toMatchObject({ ok: false, result: { error: "approval_unavailable" } });
  });

  it("a second answer that lost to the notification follows the row", async () => {
    const r = router({
      answer: vi.fn(async () => ({
        ok: false,
        summary: "That was already answered.",
        error: "already_declined",
        decision: view("declined"),
      })),
    });
    expect(
      (
        await approveDeviceAct(
          deps(r, async () => "allow"),
          ACT,
        )
      ).ok,
    ).toBe(false);
  });
});

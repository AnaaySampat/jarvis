import { describe, expect, it, vi } from "vitest";

const noted = vi.hoisted(() => vi.fn());
const approval = vi.hoisted(() => vi.fn());
vi.mock("./memory/contactChoices", () => ({ noteContactSent: noted }));
vi.mock("./memory/approvals", () => ({ noteApproval: approval }));

import { collectDecisions } from "./decisions";
import type { DecisionView } from "./platform";

const view = (state: DecisionView["state"], ok: boolean): DecisionView => ({
  id: state,
  kind: "message",
  title: "Send to Priya Shah?",
  body: "on my way",
  state,
  answeredBy: "notification",
  expiresAt: 0,
  ok,
  summary: "",
  payload: { name: "Priya Shah", app: "whatsapp" },
});

describe("decisions answered on the notification", () => {
  it("remembers the contact only for a send that went through", async () => {
    const got = await collectDecisions(async () => [
      view("done", true),
      view("failed", false),
      view("declined", false),
      view("expired", false),
    ]);
    expect(got).toHaveLength(4);
    expect(noted).toHaveBeenCalledTimes(1);
    expect(noted).toHaveBeenCalledWith("Priya Shah");
  });

  it("records every answer, but not one that expired unanswered", async () => {
    approval.mockClear();
    await collectDecisions(async () => [
      view("done", true),
      view("failed", false),
      view("declined", false),
      view("expired", false),
      { ...view("declined", false), kind: "question" },
    ]);
    expect(approval.mock.calls.map(([e]) => e.yes)).toEqual([true, true, false]);
    expect(approval).toHaveBeenCalledWith({
      kind: "message",
      contact: "Priya Shah",
      app: "whatsapp",
      yes: false,
      via: "notification",
    });
  });
});
